import type { ActionRequestInit } from "@farm.js/islx/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeFarmCacheInvalidations,
  FARM_CACHE_INVALIDATION_HEADER,
  subscribeFarmCacheInvalidation,
} from "../cache-invalidation";
import { getFarmClientDataCache } from "../client-cache";
import { createFarmDeploymentMismatchResponse } from "../deployment";
import { farmIslandsLazyActionInterceptor } from "../islands-action-call";
import { farmIslandsActionInterceptor } from "../islands-action-client";
// What a page that runs a server query has loaded: the runtime that keeps the query making a call.
import "../server-query-runtime";
import { FARM_SERVER_QUERY_RESULT_VERSION } from "../server-query-protocol";

const call = { id: "action-id", args: [] };

/** Makes a call as the server query of `key` does. */
function callAsQuery<T>(key: string, makeCall: () => T): T {
  const serverQueryGlobal = globalThis as Record<
    symbol,
    { active?: { provisionalKey: string; owner: object }[] } | undefined
  >;
  const state = (serverQueryGlobal[Symbol.for("farm.serverQueryClientState")] ??= { active: [] });
  const active = (state.active ??= []);
  active.push({ provisionalKey: key, owner: {} });
  try {
    return makeCall();
  } finally {
    active.pop();
  }
}

describe.each([
  ["islands mode's action interceptor", farmIslandsLazyActionInterceptor],
  ["the action interceptor other renderers install", farmIslandsActionInterceptor],
])("%s", (_name, interceptor) => {
  afterEach(() => {
    getFarmClientDataCache().delete("todos");
    vi.unstubAllGlobals();
  });

  it("returns the value of Farm's result, and drops the keys the action invalidated", async () => {
    const dropped: string[] = [];
    const unsubscribe = subscribeFarmCacheInvalidation((key) => dropped.push(key));
    try {
      const value = await interceptor(call, async () => ({
        __farmAction: { invalidations: ["todos"] },
        value: { saved: true },
      }));
      expect(value).toEqual({ saved: true });
      expect(dropped).toContain("todos");
    } finally {
      unsubscribe();
    }
  });

  it("passes a plain result through", async () => {
    expect(await interceptor(call, async () => 5)).toBe(5);
  });

  it("throws a declared failure as the ServerFnFailure it was", async () => {
    const failure = interceptor(call, async () => ({
      __farmAction: {
        invalidations: [],
        error: { name: "ServerFnFailure", code: "TAKEN", status: 409, message: "Taken", data: 1 },
      },
    }));
    await expect(failure).rejects.toMatchObject({
      name: "ServerFnFailure",
      code: "TAKEN",
      status: 409,
      data: 1,
      message: "Taken",
    });
  });

  it("throws what the RSC engine throws for a failure it does not declare", async () => {
    const failure = interceptor(call, async () => {
      throw new Error("Server action failed: 500");
    });
    await expect(failure).rejects.toMatchObject({
      name: "ServerActionError",
      message: "Server function failed",
    });
  });

  it("drops the pages fetched before an action failed, and keeps them after a query", async () => {
    const clearCache = vi.fn();
    vi.stubGlobal("__FARM_SPA_ROUTER__", { clearCache });
    const fail = async () => {
      throw new Error("Server action failed: 500");
    };
    await expect(interceptor(call, fail)).rejects.toThrow();
    expect(clearCache).toHaveBeenCalledTimes(1);
    await expect(callAsQuery("todos", () => interceptor(call, fail))).rejects.toThrow();
    expect(clearCache).toHaveBeenCalledTimes(1);
  });

  it("drops the keys an action invalidated before it failed", async () => {
    const dropped: string[] = [];
    const unsubscribe = subscribeFarmCacheInvalidation((key) => dropped.push(key));
    const response = new Response("Server action failed", {
      status: 500,
      headers: { [FARM_CACHE_INVALIDATION_HEADER]: encodeFarmCacheInvalidations(["todos"])! },
    });
    try {
      const failure = interceptor(call, async () => {
        throw Object.assign(new Error("Server action failed: 500"), { response });
      });
      await expect(failure).rejects.toMatchObject({ name: "ServerActionError" });
      expect(dropped).toEqual(["todos"]);
    } finally {
      unsubscribe();
    }
  });

  it("names the deployment that rendered the page with each call", async () => {
    const sent: unknown[] = [];
    const next = async (request?: ActionRequestInit) => sent.push(request?.headers);
    await interceptor(call, next);
    vi.stubGlobal("__FARM_DEPLOYMENT_ID__", "release-a");
    await interceptor(call, next);
    expect(sent).toEqual([undefined, { "x-farm-deployment-id": "release-a" }]);
  });

  it("reports a call another deployment refused, and throws its error", async () => {
    vi.stubGlobal("__FARM_DEPLOYMENT_ID__", "release-a");
    const dispatched: Event[] = [];
    vi.stubGlobal("dispatchEvent", (event: Event) => dispatched.push(event));
    const refused = Object.assign(new Error("Server action failed: 409"), {
      response: createFarmDeploymentMismatchResponse({
        clientDeploymentId: "release-a",
        serverDeploymentId: "release-b",
      }),
    });
    const error = await interceptor(call, () => Promise.reject(refused)).catch((error) => error);
    expect(error).toMatchObject({
      name: "FarmDeploymentMismatchError",
      clientDeploymentId: "release-a",
      serverDeploymentId: "release-b",
    });
    expect(dispatched).toMatchObject([{ type: "farm:deployment-mismatch", detail: error }]);
  });

  it("does not take an action's own 409 for another deployment", async () => {
    vi.stubGlobal("__FARM_DEPLOYMENT_ID__", "release-a");
    const dispatchEvent = vi.fn();
    vi.stubGlobal("dispatchEvent", dispatchEvent);
    const failed = Object.assign(new Error("Server action failed: 409"), {
      response: new Response("", {
        status: 409,
        headers: { "x-farm-deployment-id": "release-a" },
      }),
    });
    await expect(interceptor(call, () => Promise.reject(failed))).rejects.toMatchObject({
      name: "ServerActionError",
    });
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it("sends the call when it is made", () => {
    let sent = false;
    void interceptor(call, async () => {
      sent = true;
      return 1;
    });
    expect(sent).toBe(true);
  });

  it("takes the server query making the call when it is made, not when its result arrives", async () => {
    const result = (data: string[]) => ({
      __farmAction: { invalidations: [] },
      value: {
        __farmServerQuery: {
          version: FARM_SERVER_QUERY_RESULT_VERSION,
          key: "todos",
          staleTime: 60_000,
          updatedAt: Date.now(),
        },
        data,
      },
    });

    // A query that a newer one has replaced: what its call returns does not fill the cache.
    let respond!: (value: unknown) => void;
    const pending = callAsQuery("todos", () =>
      interceptor(call, () => new Promise((resolve) => (respond = resolve))),
    );
    respond(result(["stale"]));
    expect(await pending).toEqual(["stale"]);
    expect(getFarmClientDataCache().get("todos")).toBeUndefined();

    // A call no query made fills it.
    expect(await interceptor(call, async () => result(["fresh"]))).toEqual(["fresh"]);
    expect(getFarmClientDataCache().get("todos")?.data).toEqual(["fresh"]);
  });
});
