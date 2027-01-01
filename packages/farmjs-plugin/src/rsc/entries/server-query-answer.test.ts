import { afterEach, describe, expect, it, vi } from "vitest";
import { generateClientEntry } from "./client.js";
import type { EntryContext } from "../types.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: undefined,
  actionsEnabled: true,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId: "server-query-test",
  debug: false,
};

/** The entry's server function callback, sending one call and reading `answer` for it. */
async function call(owner: object | undefined, answer: Record<string, unknown>) {
  const entry = generateClientEntry(context);
  const start = entry.indexOf("setServerCallback(async (id, args) => {");
  const source = entry.slice(start, entry.indexOf("\n});\n", start) + "\n});\n".length);
  let callback: ((id: string, args: unknown[]) => Promise<unknown>) | undefined;
  const sent: Headers[] = [];
  const setPayload = vi.fn();
  const refetch = vi.fn();
  const scope = {
    setServerCallback: (fn: typeof callback) => (callback = fn),
    debug: () => {},
    beginFarmServerQueryAction: () => ({ owner }),
    completeFarmServerQueryAction: (_invocation: unknown, data: unknown) => data,
    shouldApplyFarmServerQueryActionResult: () => true,
    createTemporaryReferenceSet: () => ({}),
    encodeReply: async () => "[]",
    createFarmDeploymentRequestHeaders: (_id: string, init: HeadersInit) => new Headers(init),
    farmDeploymentId: "server-query-test",
    isFarmDeploymentMismatchResponse: () => false,
    fetch: async (_url: string, init: { headers: Headers }) => {
      sent.push(init.headers);
      return { ok: true, body: {} };
    },
    createFromReadableStream: async () => answer,
    setPayloadRef: { current: setPayload },
    farmRefetchRef: { current: refetch },
    farmNavigateRef: { current: vi.fn() },
    applyFarmCacheInvalidations: () => {},
    location: { href: "https://app.test/shop", pathname: "/shop", search: "" },
    createFarmServerFnTransportError: () => new Error("failed"),
  };
  new Function(...Object.keys(scope), source)(...Object.values(scope));
  return { data: await callback!("action-id", []), headers: sent[0]!, setPayload, refetch };
}

afterEach(() => vi.restoreAllMocks());

describe("the RSC browser entry and the answer to a call", () => {
  it("asks for the data of a query only, and leaves the page as it is", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const query = await call({}, { returnValue: { ok: true, data: "orders" } });
    expect(query.headers.get("x-farm-server-query")).toBe("1");
    expect(query.data).toBe("orders");
    expect(query.setPayload).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();

    // A server of another version may still send the page.
    const page = { rootContent: "page", returnValue: { ok: true, data: "orders" } };
    const older = await call({}, page);
    expect(older.data).toBe("orders");
    expect(older.setPayload).not.toHaveBeenCalled();
  });

  it("shows the page that comes with the answer of a server function", async () => {
    const page = { rootContent: "page", returnValue: { ok: true, data: "saved" } };
    const save = await call(undefined, page);
    expect(save.headers.get("x-farm-server-query")).toBeNull();
    expect(save.data).toBe("saved");
    expect(save.setPayload).toHaveBeenCalledExactlyOnceWith(page);
    expect(save.refetch).not.toHaveBeenCalled();
  });

  it("loads the page when it could not come with the answer of a server function", async () => {
    // The item was deleted, or the visitor signed out: the page answers that for itself.
    const remove = await call(undefined, { returnValue: { ok: true, data: "deleted" } });
    expect(remove.data).toBe("deleted");
    expect(remove.setPayload).not.toHaveBeenCalled();
    expect(remove.refetch).toHaveBeenCalledExactlyOnceWith("https://app.test/shop");
  });
});
