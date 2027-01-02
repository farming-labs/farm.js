// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFarmClientDataCache } from "../client-cache";
import {
  disposePersistedClientCache,
  flushPersistedClientCache,
  initPersistedClientCache,
  type FarmClientCacheAdapter,
  type PersistedEntry,
} from "../client-cache-persistence";
import type { ServerQuery } from "../server-query";
import { createFarmServerQueryResult } from "../server-query-protocol";
import {
  beginFarmServerQueryAction,
  completeFarmServerQueryAction,
  createServerQueryCallKey,
  fetchServerQuery,
} from "../server-query-runtime";

type Posts = { at: Date }[];
type Input = { tag: string };

/** The device, which outlives the page. It stores text, as localStorage does. */
const device = new Map<string, string>();
let deviceAnswers = Promise.resolve();
const adapter: FarmClientCacheAdapter = {
  async keys() {
    await deviceAnswers;
    return Array.from(device.keys());
  },
  get: async (key) => JSON.parse(device.get(key) ?? "null") as PersistedEntry | null,
  set: async (key, entry) => void device.set(key, JSON.stringify(entry)),
  delete: async (key) => void device.delete(key),
  clear: async () => device.clear(),
};

/** A page load: every module has a new reference for the query, and the cache is empty. */
function loadPage(answer: (input: Input) => Promise<Posts>) {
  disposePersistedClientCache();
  getFarmClientDataCache().clear();
  initPersistedClientCache(adapter, { flushDelayMs: 0 });
  return (async (input: Input) => {
    const invocation = beginFarmServerQueryAction("src/queries.ts#posts", [input]);
    return completeFarmServerQueryAction(
      invocation,
      createFarmServerQueryResult(await answer(input), {
        key: `["posts",${JSON.stringify(input.tag)}]`,
        staleTime: 0,
        updatedAt: Date.now(),
        persist: true,
      }),
    );
  }) as unknown as ServerQuery<Input, Posts>;
}

const never = () => new Promise<Posts>(() => {});
const read = (query: ServerQuery<Input, Posts>, tag: string) =>
  getFarmClientDataCache().get<Posts>(createServerQueryCallKey(query, { tag }));
const soon = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a persisted server query", () => {
  beforeEach(async () => {
    device.clear();
    deviceAnswers = Promise.resolve();
    const query = loadPage(async () => [{ at: new Date(1) }]);
    await soon();
    await fetchServerQuery(query, { tag: "a" });
    await flushPersistedClientCache();
  });
  afterEach(() => {
    disposePersistedClientCache();
    getFarmClientDataCache().clear();
    vi.restoreAllMocks();
  });

  it("shows its stored result after a reload, while the request runs", async () => {
    const query = loadPage(never);
    await soon();
    void fetchServerQuery(query, { tag: "a" });
    await soon();
    expect(read(query, "a")).toMatchObject({ data: [{ at: new Date(1) }], fetching: true });
  });

  it("shows it, too, when the device answers after the request started", async () => {
    let answer = () => {};
    deviceAnswers = new Promise((resolve) => (answer = resolve));
    const query = loadPage(never);
    const changes = vi.fn();
    getFarmClientDataCache().subscribe(createServerQueryCallKey(query, { tag: "a" }), changes);
    void fetchServerQuery(query, { tag: "a" });
    await soon();
    expect(read(query, "a")).toMatchObject({ data: undefined, fetching: true });

    changes.mockClear();
    answer();
    await soon();
    expect(read(query, "a")).toMatchObject({ data: [{ at: new Date(1) }], fetching: true });
    expect(changes).toHaveBeenCalled();
  });

  it("replaces it with the answer", async () => {
    const query = loadPage(async () => [{ at: new Date(2) }]);
    await soon();
    await fetchServerQuery(query, { tag: "a" });
    await flushPersistedClientCache();
    expect(read(query, "a")).toMatchObject({ data: [{ at: new Date(2) }], fetching: false });

    const next = loadPage(never);
    await soon();
    void fetchServerQuery(next, { tag: "a" });
    await soon();
    expect(read(next, "a")?.data).toEqual([{ at: new Date(2) }]);
  });

  it("keeps it beside the error when the request fails", async () => {
    const query = loadPage(async () => {
      throw new Error("offline");
    });
    await soon();
    await expect(fetchServerQuery(query, { tag: "a" })).rejects.toThrow("offline");
    expect(read(query, "a")).toMatchObject({
      data: [{ at: new Date(1) }],
      error: new Error("offline"),
      fetching: false,
    });
  });

  it("does not show it for another input", async () => {
    const query = loadPage(never);
    await soon();
    void fetchServerQuery(query, { tag: "b" });
    await soon();
    expect(read(query, "b")?.data).toBeUndefined();
  });
});
