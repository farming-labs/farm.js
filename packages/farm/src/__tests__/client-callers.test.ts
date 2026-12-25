import { expect, it } from "vitest";
import * as callers from "../client-callers";
import * as client from "../client";

it("holds the client entry's own API and integration callers", () => {
  // The same functions, so a caller made on either side shares its caches and error classes.
  const { createStore: _createStore, ...shared } = callers;
  for (const [name, value] of Object.entries(shared)) {
    expect(client[name as keyof typeof client], name).toBe(value);
  }
  const factories = Object.keys(client).filter((name) =>
    /^(create(Api|API|Integration)|createServerAPI|integration)/.test(name),
  );
  expect(factories).toContain("createApiClients");
  expect(Object.keys(callers)).toEqual(expect.arrayContaining(factories));
});

it("creates a store without React for server code", () => {
  const store = callers.createStore({ count: 1 }, (api) => ({
    add: () => api.set("count", (count) => count + 1),
  }));
  expect(store.get("count")).toBe(1);
  expect(store.add()).toBe(2);
  expect(store.count.get()).toBe(2);
  expect(() => store.use("count")).toThrow("Call it in a client component");
  expect(() => store.count()).toThrow("Call it in a client component");
});
