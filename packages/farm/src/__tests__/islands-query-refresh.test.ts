import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberFarmRenderedPage } from "../client/rendered-url";
import { getFarmClientDataCache } from "../client-cache";
import { FARM_FORM_ACTION_HEADER } from "../form-actions";
import { createServerReference } from "../islx/client";
import { fetchServerQuery } from "../server-query-client";

const events: string[] = [];
let failing: string | undefined;
// A client module's imports of two server queries and a server function.
const orders = createServerReference("orders", undefined, "orders") as never;
const totals = createServerReference("totals", undefined, "totals") as never;
const save = createServerReference("save", undefined, "save");

beforeEach(() => {
  events.length = 0;
  failing = undefined;
  vi.stubGlobal("__FARM_SPA_ROUTER__", {
    refresh: async () => {
      events.push("refresh");
    },
  });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const id = new Headers(init.headers).get(FARM_FORM_ACTION_HEADER)!;
    events.push(id);
    // Long enough for the calls after this one to wait for it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return id === failing ? new Response(null, { status: 500 }) : Response.json({ result: id });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  getFarmClientDataCache().clear();
});

it("refreshes the page after a server function, not after a server query", async () => {
  expect(await fetchServerQuery(orders, undefined)).toBe("orders");
  expect(events).toEqual(["orders"]);
  expect(await save()).toBe("save");
  expect(events).toEqual(["orders", "save", "refresh"]);
});

it("refreshes the page after a query called as a function", async () => {
  expect(await (orders as () => Promise<unknown>)()).toBe("orders");
  expect(events).toEqual(["orders", "refresh"]);
});

it("leaves a not-found page on screen, which a refresh would load as a document", async () => {
  vi.stubGlobal("__FARM_STATUS_PAGE__", undefined);
  // The props of the document stay as they are when another page shows in it.
  const props = { __farmStatus: { key: "not-found" } };
  vi.stubGlobal("__FARM_PROPS__", props);
  expect(await save()).toBe("save");
  rememberFarmRenderedPage(props);
  await save();
  expect(events).toEqual(["save", "save"]);
  // An app page shows at the same URL now: it was created since, or an error is over.
  rememberFarmRenderedPage({});
  await save();
  expect(events).toEqual(["save", "save", "save", "refresh"]);
});

it("tells calls that wait for each other apart", async () => {
  const first = fetchServerQuery(orders, undefined);
  await vi.waitFor(() => expect(events).toEqual(["orders"]));
  await Promise.all([first, save(), fetchServerQuery(totals, undefined)]);
  await save();
  expect(events).toEqual(["orders", "save", "refresh", "totals", "save", "refresh"]);
});

it("keeps them apart after a query fails", async () => {
  failing = "orders";
  const read = expect(fetchServerQuery(orders, undefined)).rejects.toThrow();
  await vi.waitFor(() => expect(events).toEqual(["orders"]));
  const saved = save();
  await read;
  await saved;
  expect(events).toEqual(["orders", "save", "refresh"]);
});
