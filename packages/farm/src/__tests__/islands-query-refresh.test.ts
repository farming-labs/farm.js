import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberFarmRenderedPage } from "../client/rendered-url";
import { getFarmClientDataCache } from "../client-cache";
import { FARM_FORM_ACTION_HEADER } from "../form-actions";
import { createServerReference } from "../islx/client";
import { fetchServerQuery } from "../server-query-client";

const events: string[] = [];
// The same, with the answers.
const log: string[] = [];
const record = (event: string) => {
  events.push(event);
  log.push(event);
};
let failing: string | undefined;
/** What the answer to a read of `orders` waits for. */
let held: Promise<void> | undefined;
// A client module's imports of two server queries and a server function.
const orders = createServerReference("orders", undefined, "orders") as never;
const totals = createServerReference("totals", undefined, "totals") as never;
const save = createServerReference("save", undefined, "save");

beforeEach(() => {
  events.length = log.length = 0;
  failing = held = undefined;
  vi.stubGlobal("__FARM_SPA_ROUTER__", {
    refresh: async () => {
      record("refresh");
    },
  });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const id = new Headers(init.headers).get(FARM_FORM_ACTION_HEADER)!;
    record(id);
    // Long enough for the calls after this one to wait for it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (id === "orders") await held;
    log.push(`answer ${id}`);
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

it("reads queries together, after the server functions called before them", async () => {
  const saved = save();
  await Promise.all([fetchServerQuery(orders, undefined), fetchServerQuery(totals, undefined)]);
  await saved;
  expect(log).toEqual([
    "save",
    "answer save",
    "refresh",
    "orders",
    "totals",
    "answer orders",
    "answer totals",
  ]);
});

it("does not hold a server function back for the queries that run", async () => {
  let release!: () => void;
  held = new Promise((resolve) => (release = resolve));
  const read = fetchServerQuery(orders, undefined);
  await vi.waitFor(() => expect(events).toEqual(["orders"]));
  expect(await save()).toBe("save");
  expect(log).toEqual(["orders", "save", "answer save", "refresh"]);
  release();
  expect(await read).toBe("orders");
});

it("refreshes for a server function called after a query that fails", async () => {
  failing = "orders";
  const read = expect(fetchServerQuery(orders, undefined)).rejects.toThrow();
  await vi.waitFor(() => expect(events).toEqual(["orders"]));
  const saved = save();
  await read;
  await saved;
  expect(events).toEqual(["orders", "save", "refresh"]);
});
