// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClients } from "../api/client";
import { createEndpoint } from "../api/endpoint";
import { _runWithAPIRequestRuntime } from "../api/server-context";
import { createIntegrationClients } from "../client";
import { endpoint } from "../integration-api";
import { _runWithCurrentRequest } from "../server/request";

const get = createEndpoint({ method: "GET" }, () => ({ value: 1 }));
type Router = { value: { get: typeof get } };

describe("API client error messages", () => {
  async function readMessage(response: Response) {
    const { apiClient } = createApiClients<Router>({
      baseURL: "https://farm.test/api",
      fetch: async () => response,
    });
    return (await apiClient.value.get()).error?.message;
  }

  it("names the status alone when the response has no status text", async () => {
    expect(await readMessage(Response.json({ error: "Missing" }, { status: 404 }))).toBe(
      "HTTP 404",
    );
    expect(await readMessage(new Response(null, { status: 503 }))).toBe("HTTP 503");
  });

  it("keeps the status text of a response that has one", async () => {
    expect(
      await readMessage(new Response(null, { status: 409, statusText: "Seat already taken" })),
    ).toBe("HTTP 409: Seat already taken");
  });

  it("gives an in-process call the same message", async () => {
    const { api } = createApiClients<Router>();
    const dispatch = async () => Response.json({ error: "Missing" }, { status: 404 });
    const result = await _runWithAPIRequestRuntime({ basePath: "/api", dispatch }, () =>
      _runWithCurrentRequest(new Request("https://farm.test/page"), () => api.value.get()),
    );
    expect(result.error?.message).toBe("HTTP 404");
  });
});

describe("integration client error messages", () => {
  const sources = { demo: { read: endpoint.get<{ value: number }>("/api/demo/read") } };

  afterEach(() => vi.unstubAllGlobals());

  async function readError(response: Response) {
    vi.stubGlobal("window", { location: { origin: "https://farm.test" } });
    const { apiClient } = createIntegrationClients(sources, {
      baseURL: "https://farm.test",
      fetch: async () => response,
    });
    return (await apiClient.demo.read()).error;
  }

  it("reads the message of an error object", async () => {
    const body = { error: { code: "card_declined", message: "Your card was declined." } };
    const error = await readError(Response.json(body, { status: 402 }));
    expect(error).toMatchObject({
      message: "Your card was declined.",
      status: 402,
      data: body,
    });
  });

  it.each([
    ["an error string", { error: "Unauthorized", message: "Ignored" }, "Unauthorized"],
    ["a message", { message: "Try again later" }, "Try again later"],
    ["a message beside an error code", { error: 1042, message: "Rate limited" }, "Rate limited"],
    ["an error code alone", { error: 1042 }, "1042"],
    ["an error object without a message", { error: { issues: [] } }, "Integration request failed."],
    ["no message at all", { code: "unknown" }, "Integration request failed."],
  ])("reads %s", async (_name, body, message) => {
    expect((await readError(Response.json(body, { status: 400 })))?.message).toBe(message);
  });

  it("has a message for an empty body", async () => {
    expect((await readError(new Response(null, { status: 502 })))?.message).toBe(
      "Integration request failed.",
    );
    expect(
      (await readError(new Response(null, { status: 502, statusText: "Bad Gateway" })))?.message,
    ).toBe("Bad Gateway");
  });
});
