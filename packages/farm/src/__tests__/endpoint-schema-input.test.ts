// @vitest-environment node
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createApiClients } from "../api/client";
import { createEndpoint } from "../api/endpoint";
import { createRouteFactory } from "../api/route";
import { invokeAPIRouteEndpoint } from "../api/runtime";
import { _runWithAPIRequestRuntime } from "../api/server-context";
import { _runWithCurrentRequest } from "../server/request";
import { multipart, toFormData } from "../api/transport";

it("reaches a schema-less GET handler without yielding to a later plain GET", async () => {
  const order: string[] = [];
  const endpoint = createEndpoint(() => order.push("endpoint"));
  const plain = () => order.push("plain");

  await Promise.all([
    invokeAPIRouteEndpoint(endpoint, new Request("https://farm.test/api/items")),
    invokeAPIRouteEndpoint(plain, new Request("https://farm.test/api/items")),
  ]);

  expect(order).toEqual(["endpoint", "plain"]);
});

it("passes parsed inputs through without schemas", async () => {
  const endpoint = createEndpoint(({ query, body, headers, params }) => ({
    query,
    body,
    source: headers["x-source"],
    params,
  }));
  const request = new Request("https://farm.test/api/items/42?tag=a&tag=b", {
    method: "POST",
    headers: { "content-type": "application/json", "x-source": "web" },
    body: JSON.stringify({ count: 0 }),
  });

  const response = await invokeAPIRouteEndpoint(endpoint, request, { id: "42" });
  expect(await response.json()).toEqual({
    query: { tag: ["a", "b"] },
    body: { count: 0 },
    source: "web",
    params: { id: "42" },
  });
});

it("validates and transforms route params when they are the only schema", async () => {
  const route = createRouteFactory().get("/api/items/[id]", {
    input: { params: z.object({ id: z.string().regex(/^\d+$/).transform(Number) }) },
    handler: (_, { params }) => params,
  });
  const get = (id: string) =>
    invokeAPIRouteEndpoint(route.endpoint, new Request(`https://farm.test/api/items/${id}`), {
      id,
    });

  expect(await (await get("42")).json()).toEqual({ id: 42 });
  const invalid = await get("abc");
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: "Invalid route parameters" });
});

it("returns the query error before validating an invalid body", async () => {
  const checkBody = vi.fn(() => false);
  const endpoint = createEndpoint(
    {
      query: z.object({ page: z.string().refine(async () => false) }),
      body: z.object({ title: z.string().refine(checkBody) }),
    },
    () => ({ ok: true }),
  );
  const request = new Request("https://farm.test/api/items?page=bad", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "" }),
  });

  const response = await invokeAPIRouteEndpoint(endpoint, request);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: "Invalid query parameters" });
  expect(checkBody).not.toHaveBeenCalled();
});

it("validates raw input once for both HTTP and local paired callers", async () => {
  const endpoint = createEndpoint(
    {
      method: "POST",
      body: z.object({ count: z.string().transform(Number), label: z.string().default("default") }),
      query: z.object({ page: z.string().default("1").transform(Number) }),
      openapi: {
        security: "bearer",
        responses: {
          201: {
            body: "json",
            schema: { type: "object", properties: { ok: { type: "boolean" } } },
          },
          204: { body: "empty" },
        },
      },
      mcp: {
        name: "create_count",
        description: "Create a parsed count.",
        destructiveHint: false,
      },
    },
    ({ body, query }) => ({ ...body, page: query.page }),
  );
  expect(endpoint.__openapi).toEqual({
    security: "bearer",
    responses: {
      201: {
        body: "json",
        schema: { type: "object", properties: { ok: { type: "boolean" } } },
      },
      204: { body: "empty" },
    },
  });
  expect(endpoint.__mcp).toEqual({
    name: "create_count",
    description: "Create a parsed count.",
    destructiveHint: false,
  });
  const dispatch = (request: Request) => invokeAPIRouteEndpoint(endpoint, request);
  const { api, apiClient } = createApiClients<{ count: { post: typeof endpoint } }>({
    baseURL: "https://farm.test",
    fetch: (url, init) => dispatch(new Request(url, init)),
  });
  const input = { body: { count: "2" }, query: { page: "3" } };
  expect((await apiClient.count.post(input)).data).toEqual({ count: 2, label: "default", page: 3 });
  const request = new Request("https://farm.test/page");
  const local = await _runWithCurrentRequest(request, () =>
    _runWithAPIRequestRuntime({ basePath: "/api", dispatch }, () => api.count.post(input)),
  );
  expect(local.data).toEqual({ count: 2, label: "default", page: 3 });
});

it("retains multipart input types while passing parsed output to the handler", async () => {
  const endpoint = createEndpoint(
    { method: "POST", body: multipart(z.object({ count: z.string().transform(Number) })) },
    ({ body }) => body,
  );
  const response = await invokeAPIRouteEndpoint(
    endpoint,
    new Request("http://farm.test/api/count", { method: "POST", body: toFormData({ count: "2" }) }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ count: 2 });
});
